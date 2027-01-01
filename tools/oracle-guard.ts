import { execFileSync } from "node:child_process";

const listPath = "quality/oracle-guard.json";
const decision =
  "Weakening or removing a guarded contract, property test, or the contract-first ADR needs an explicit decision by a maintainer. oracle-guard is a heuristic diff check, not a proof.";

interface Revision {
  readonly directory: string;
  readonly ref: string;
}

interface GuardedChange {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}

function git(directory: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function readAt(revision: Revision, path: string): string | undefined {
  try {
    return git(revision.directory, ["show", `${revision.ref}:${path}`]);
  } catch {
    return undefined;
  }
}

function parseList(text: string | undefined): string[] {
  if (text === undefined) return [];
  const value: unknown = JSON.parse(text);
  const paths =
    value && typeof value === "object" && "paths" in value
      ? value.paths
      : undefined;
  if (!Array.isArray(paths) || paths.some((path) => typeof path !== "string"))
    throw new Error(`invalid-oracle-guard-list: ${listPath}`);
  return paths.map(String);
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line.trim().length > 0);
}

function removedLines(change: GuardedChange): string[] {
  const remaining = new Map<string, number>();
  for (const line of lines(change.after))
    remaining.set(line.trim(), (remaining.get(line.trim()) ?? 0) + 1);
  return lines(change.before).filter((line) => {
    const count = remaining.get(line.trim()) ?? 0;
    if (count === 0) return true;
    remaining.set(line.trim(), count - 1);
    return false;
  });
}

function count(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length;
}

function lostMatches(
  change: GuardedChange,
  patterns: readonly RegExp[],
): string[] {
  return patterns
    .filter(
      (pattern) => count(change.after, pattern) < count(change.before, pattern),
    )
    .map((pattern) => `removed ${pattern.source}`);
}

function collectRequired(value: unknown, path: string): string[] {
  if (Array.isArray(value))
    return value.flatMap((item, index) =>
      collectRequired(item, `${path}[${String(index)}]`),
    );
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const nested = collectRequired(child, `${path}.${key}`);
    if (key !== "required" || !Array.isArray(child)) return nested;
    const names: unknown[] = child;
    return [
      ...names
        .filter((name) => typeof name === "string")
        .map((name) => `${path}.${name}`),
      ...nested,
    ];
  });
}

function requiredFields(text: string): string[] {
  const found: string[] = [];
  try {
    found.push(...collectRequired(JSON.parse(text), "$"));
    return found;
  } catch {
    for (const match of text.matchAll(/"required"\s*:\s*\[([^\]]*)\]/g))
      for (const name of (match[1] ?? "").matchAll(/"([^"]+)"/g))
        found.push(name[1] ?? "");
    return found;
  }
}

function missingRequired(change: GuardedChange): string[] {
  const after = requiredFields(change.after);
  return requiredFields(change.before)
    .filter((name) => {
      const index = after.indexOf(name);
      if (index === -1) return true;
      after.splice(index, 1);
      return false;
    })
    .map((name) => `removed required field ${name}`);
}

function runs(text: string): number[] {
  const values = [...text.matchAll(/numRuns\s*:\s*(\d+)/g)].map((match) =>
    Number(match[1]),
  );
  return values.length > 0 ? values.sort((a, b) => a - b) : [100];
}

function reducedRuns(change: GuardedChange): string[] {
  const before = runs(change.before);
  const after = runs(change.after);
  return before.some((value, index) => (after[index] ?? 0) < value)
    ? ["reduced numRuns"]
    : [];
}

const constraintPatterns = [
  /\.min\(/g,
  /\.max\(/g,
  /\.int\(/g,
  /\.safe\(/g,
  /\.regex\(/g,
  /\.refine\(/g,
  /\.positive\(/g,
  /\.nonnegative\(/g,
  /\.length\(/g,
  /"minLength"/g,
  /"maxLength"/g,
  /"minimum"/g,
  /"maximum"/g,
  /"minItems"/g,
  /"maxItems"/g,
  /"pattern"/g,
  /"const"/g,
  /"enum"/g,
  /"additionalProperties"\s*:\s*false/g,
];

const lowerBounds: readonly (readonly [RegExp, string])[] = [
  [/\.min\(\s*(-?\d+(?:\.\d+)?)/g, ".min"],
  [/\.length\(\s*(\d+)/g, ".length"],
  [/"(?:minimum|minLength|minItems)"\s*:\s*(-?\d+(?:\.\d+)?)/g, "minimum"],
];
const upperBounds: readonly (readonly [RegExp, string])[] = [
  [/\.max\(\s*(-?\d+(?:\.\d+)?)/g, ".max"],
  [/"(?:maximum|maxLength|maxItems)"\s*:\s*(-?\d+(?:\.\d+)?)/g, "maximum"],
];

function bounds(text: string, pattern: RegExp): number[] {
  return [...text.matchAll(pattern)]
    .map((match) => Number(match[1]))
    .sort((a, b) => a - b);
}

function loosenedBounds(change: GuardedChange): string[] {
  const findings: string[] = [];
  for (const [pattern, name] of lowerBounds) {
    const before = bounds(change.before, pattern);
    const after = bounds(change.after, pattern);
    if (before.some((value, index) => (after[index] ?? -Infinity) < value))
      findings.push(`lowered ${name} bound`);
  }
  for (const [pattern, name] of upperBounds) {
    const before = bounds(change.before, pattern).reverse();
    const after = bounds(change.after, pattern).reverse();
    if (before.some((value, index) => (after[index] ?? Infinity) > value))
      findings.push(`raised ${name} bound`);
  }
  return findings;
}

function netRemoved(change: GuardedChange): string[] {
  const removed = lines(change.before).length - lines(change.after).length;
  return removed > 0 ? [`net-removed ${String(removed)} lines`] : [];
}

function propertyFindings(change: GuardedChange): string[] {
  const added = lines(change.after).filter(
    (line) => !lines(change.before).includes(line),
  );
  const skipped = added.some((line) =>
    /\.(skip|only|todo)\b|\b(skip|todo)\s*:\s*true/.test(line),
  );
  return [
    ...lostMatches(change, [/fc\.assert\(/g, /fc\.property\(/g]),
    ...reducedRuns(change),
    ...(skipped ? ["added skip, only, or todo"] : []),
  ];
}

function contentFindings(change: GuardedChange): string[] {
  if (/\.property\.test\.[cm]?[jt]s$/.test(change.path))
    return propertyFindings(change);
  if (
    (change.path.startsWith("tools/oracle-guard") ||
      change.path.startsWith(".github/workflows/oracle-guard")) &&
    change.before !== change.after
  )
    return ["changed the guard itself"];
  if (removedLines(change).length === 0) return [];
  if (change.path.startsWith("docs/adr/")) return ["removed or changed lines"];
  if (change.path === listPath) return [];
  if (
    change.path.startsWith("tools/oracle-guard") ||
    change.path.startsWith(".github/workflows/oracle-guard")
  )
    return ["removed or changed lines in the guard itself"];
  return [
    ...missingRequired(change),
    ...lostMatches(change, constraintPatterns),
    ...loosenedBounds(change),
    ...netRemoved(change),
  ];
}

function guardedPaths(revisions: {
  readonly base: Revision;
  readonly head: Revision;
}): { readonly paths: string[]; readonly findings: string[] } {
  const before = parseList(readAt(revisions.base, listPath));
  const after = parseList(readAt(revisions.head, listPath));
  const findings = before
    .filter((path) => !after.includes(path))
    .map((path) => `${listPath}: removed guarded path ${path}`);
  if (before.length > 0 && readAt(revisions.head, listPath) === undefined)
    findings.push(`${listPath}: deleted`);
  return { paths: [...new Set([...before, ...after])], findings };
}

export function oracleGuardFindings(input: {
  readonly directory: string;
  readonly base: string;
  readonly head: string;
}): string[] {
  const base = { directory: input.directory, ref: input.base };
  const head = { directory: input.directory, ref: input.head };
  const guarded = guardedPaths({ base, head });
  const findings = [...guarded.findings];
  for (const path of guarded.paths) {
    const before = readAt(base, path);
    const after = readAt(head, path);
    if (before === undefined) continue;
    if (after === undefined) {
      findings.push(`${path}: deleted or renamed away`);
      continue;
    }
    findings.push(
      ...contentFindings({ path, before, after }).map(
        (finding) => `${path}: ${finding}`,
      ),
    );
  }
  return findings;
}

function main(): void {
  const [base, head = "HEAD"] = process.argv.slice(2);
  if (!base) throw new Error("usage: node tools/oracle-guard.ts <base> [head]");
  const mergeBase = git(process.cwd(), ["merge-base", base, head]).trim();
  const findings = oracleGuardFindings({
    directory: process.cwd(),
    base: mergeBase,
    head,
  });
  if (findings.length === 0) {
    process.stdout.write("oracle-guard: no guarded contract was weakened.\n");
    return;
  }
  process.stderr.write(
    `oracle-guard: this change looks like it weakens a guarded contract:\n${findings
      .map((finding) => `  - ${finding}`)
      .join("\n")}\n\n${decision}\n`,
  );
  process.exitCode = 1;
}

main();
