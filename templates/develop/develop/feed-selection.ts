export function blockersOf(body: string): readonly number[] {
  const lines = body.split(/\r?\n/);
  const heading = lines.findIndex((line) => /^## Dependencies\s*$/.test(line));
  if (heading === -1) return [];
  const below = lines.slice(heading + 1);
  const next = below.findIndex((line) => /^#{1,2} /.test(line));
  const text = below
    .slice(0, next === -1 ? below.length : next)
    .join("\n")
    .replace(/\b(?:e\.g|i\.e)\./g, "example");
  const needs =
    /(?:^|[.!?]\s+|\n)\s*(?:[-*+]\s+|\d+\.\s+)?Needs\b([\s\S]*?)(?=[.!?](?:\s|$)|$)/g;
  const numbers = Array.from(text.matchAll(needs)).flatMap((sentence) =>
    Array.from(String(sentence[1]).matchAll(/#([1-9]\d*)\b/g)).map((match) =>
      Number(match[1]),
    ),
  );
  return Array.from(new Set(numbers));
}

export interface ReadyIssue {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly body: string;
  readonly createdAt: string;
  readonly bodyOmitted?: "result-too-large" | "body-limit";
}

export interface ReadyBead {
  readonly tracker: string;
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly acceptanceCriteria: string;
  readonly createdAt: string;
  readonly externalRef: string | null;
  readonly blocked: boolean;
}

export interface BlockerState {
  readonly number: number;
  readonly state: "open" | "closed" | "missing";
}

function singleLine(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]+/g, " ");
}

function markerSafe(text: string): string {
  return text.replace(/^GitHub issue:/gm, "GitHub issue\\:");
}

function validOwner(owner: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(owner);
}

function validRepository(repository: string): boolean {
  return (
    /^[a-zA-Z0-9_.-]+$/.test(repository) &&
    repository !== "." &&
    repository !== ".."
  );
}

function matchingIssueNumber(number: string, expected: number): boolean {
  return (
    /^[1-9]\d*$/.test(number) &&
    Number.isSafeInteger(expected) &&
    Number(number) === expected
  );
}

function httpsUrlOf(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function issuePathOf(url: URL): readonly [string, string, string] | null {
  const parts = url.pathname.slice(1).split("/");
  if (parts.some((part) => part === "")) return null;
  if (parts.length !== 4 || parts[2] !== "issues") return null;
  return [parts[0] ?? "", parts[1] ?? "", parts[3] ?? ""];
}

function issueRepositoryOf(
  issue: ReadyIssue,
): { readonly owner: string; readonly repository: string } | null {
  const url = httpsUrlOf(issue.url);
  if (url === null) return null;
  const parts = issuePathOf(url);
  if (parts === null) return null;
  const [owner, repository, number] = parts;
  if (!validOwner(owner) || !validRepository(repository)) return null;
  if (!matchingIssueNumber(number, issue.number)) return null;
  return { owner, repository };
}

function ticketRepository(issue: ReadyIssue): string | null {
  const repository = issueRepositoryOf(issue);
  return repository === null
    ? null
    : `${repository.owner}/${repository.repository}`;
}

function ticketText(issue: ReadyIssue): string | null {
  const repository = ticketRepository(issue);
  if (repository === null) return null;
  return `# ${singleLine(issue.title)}\n\nGitHub issue: ${repository}#${String(issue.number)}\n\n${markerSafe(issue.body)}`;
}

interface Selection {
  readonly picks: { id: string; text: string }[];
  readonly skipped: { id: string; reason: string }[];
}

function skip(result: Selection, item: { id: string; reason: string }): void {
  if (result.skipped.length < 50) result.skipped.push(item);
}

function addPick(result: Selection, issue: ReadyIssue): void {
  const id = String(issue.number);
  if (issue.bodyOmitted !== undefined) {
    skip(result, {
      id,
      reason:
        issue.bodyOmitted === "body-limit"
          ? "ticket too large"
          : "issue result too large",
    });
    return;
  }
  const text = ticketText(issue);
  if (text === null) {
    skip(result, { id, reason: "invalid issue url" });
    return;
  }
  if (new TextEncoder().encode(text).length > 65536) {
    skip(result, { id, reason: "ticket too large" });
    return;
  }
  if (result.picks.length < 20) result.picks.push({ id, text });
}

function bounded(result: Selection, ids: readonly string[]): Selection {
  while (new TextEncoder().encode(JSON.stringify(result)).length > 262144) {
    const pick = result.picks.pop();
    if (pick === undefined) throw new Error("invalid-feed-result");
    skip(result, { id: pick.id, reason: "feed result too large" });
  }
  result.skipped.sort(
    (left, right) => ids.indexOf(left.id) - ids.indexOf(right.id),
  );
  return result;
}

export function selected(
  ready: readonly ReadyIssue[],
  context: {
    readonly states: readonly BlockerState[];
    readonly active: readonly string[];
  },
): Selection {
  const { states, active } = context;
  const known = new Map(states.map((item) => [item.number, item.state]));
  const result: Selection = { picks: [], skipped: [] };
  const ordered = orderedIssues(ready);
  for (const issue of ordered) {
    const id = String(issue.number);
    const blockers = blockersOf(issue.body);
    if (
      blockers.some((number) => !Number.isSafeInteger(number)) &&
      !active.includes(id)
    ) {
      skip(result, { id, reason: "invalid blocker number" });
      continue;
    }
    const blocker = blockers.find((number) => known.get(number) !== "closed");
    const waiting =
      blocker === undefined ? undefined : `waits for #${String(blocker)}`;
    const reason = active.includes(id) ? "in work" : waiting;
    if (reason !== undefined) {
      skip(result, { id, reason });
      continue;
    }
    addPick(result, issue);
  }
  return bounded(
    result,
    ordered.map((issue) => String(issue.number)),
  );
}

function orderedIssues(ready: readonly ReadyIssue[]): readonly ReadyIssue[] {
  return ready.toSorted(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) ||
      left.number - right.number,
  );
}

export function blockerNumbersOf(
  ready: readonly ReadyIssue[],
  maximumNumbers: number,
): readonly number[] {
  const numbers = new Set<number>();
  for (const issue of orderedIssues(ready)) {
    const blockers = blockersOf(issue.body);
    if (!blockers.every(Number.isSafeInteger)) continue;
    const needed = blockers.filter((number) => !numbers.has(number));
    if (numbers.size + needed.length > maximumNumbers) continue;
    for (const number of needed) numbers.add(number);
  }
  return Array.from(numbers);
}

type MixedCandidate =
  | { readonly kind: "issue"; readonly issue: ReadyIssue }
  | { readonly kind: "bead"; readonly bead: ReadyBead };

function issueKeyOf(issue: ReadyIssue): string | null {
  const repository = issueRepositoryOf(issue);
  if (repository === null) return null;
  return `${repository.owner.toLowerCase()}/${repository.repository.toLowerCase()}#${String(issue.number)}`;
}

function githubIssueUrlKey(url: URL): string | null {
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 4 || parts[2] !== "issues") return null;
  const number = parts[3] ?? "";
  if (!/^[1-9]\d*$/.test(number)) return null;
  return `${parts[0] ?? ""}/${parts[1] ?? ""}#${number}`;
}

function externalKeyOf(reference: string | null): string | null {
  if (reference === null) return null;
  const normalized = reference.toLowerCase();
  const shorthand = /^([\w.-]+\/[\w.-]+)#([1-9]\d*)$/.exec(normalized);
  if (shorthand !== null) return `${shorthand[1] ?? ""}#${shorthand[2] ?? ""}`;
  try {
    const url = new URL(normalized);
    if (url.protocol !== "https:" || url.hostname !== "github.com") return null;
    return githubIssueUrlKey(url);
  } catch {
    return null;
  }
}

function mixedCandidates(
  ready: readonly ReadyIssue[],
  beads: readonly ReadyBead[],
): readonly MixedCandidate[] {
  const candidates: MixedCandidate[] = ready.map((issue) => ({
    kind: "issue",
    issue,
  }));
  for (const bead of beads) candidates.push({ kind: "bead", bead });
  return candidates.sort((left, right) => {
    const leftItem = left.kind === "issue" ? left.issue : left.bead;
    const rightItem = right.kind === "issue" ? right.issue : right.bead;
    const time = leftItem.createdAt.localeCompare(rightItem.createdAt);
    if (time !== 0) return time;
    if (left.kind === "issue" && right.kind === "issue")
      return left.issue.number - right.issue.number;
    if (left.kind === "issue") return -1;
    if (right.kind === "issue") return 1;
    return mixedId(left).localeCompare(mixedId(right));
  });
}

function beadPickId(id: string): string {
  const prefixed = `bead:${id}`;
  if (prefixed.length <= 64) return prefixed;
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  const digest = (hash >>> 0).toString(36).padStart(7, "0");
  return `bead:${id.slice(0, 51)}:${digest}`;
}

function mixedId(candidate: MixedCandidate): string {
  return candidate.kind === "issue"
    ? String(candidate.issue.number)
    : beadPickId(candidate.bead.id);
}

function mixedIssueReason(
  issue: ReadyIssue,
  context: {
    readonly known: ReadonlyMap<number, BlockerState["state"]>;
    readonly active: readonly string[];
  },
): string | null {
  const id = String(issue.number);
  const blockers = blockersOf(issue.body);
  if (
    blockers.some((number) => !Number.isSafeInteger(number)) &&
    !context.active.includes(id)
  )
    return "invalid blocker number";
  if (context.active.includes(id)) return "in work";
  const blocker = blockers.find(
    (number) => context.known.get(number) !== "closed",
  );
  if (blocker !== undefined) return `waits for #${String(blocker)}`;
  if (issue.bodyOmitted !== undefined)
    return issue.bodyOmitted === "body-limit"
      ? "ticket too large"
      : "issue result too large";
  return null;
}

function mixedBeadReason(
  bead: ReadyBead,
  context: {
    readonly issueKeys: ReadonlySet<string>;
    readonly active: readonly string[];
  },
): string | null {
  if (bead.blocked) return "blocked";
  if (context.active.includes(beadPickId(bead.id))) return "in work";
  const key = externalKeyOf(bead.externalRef);
  if (key !== null && context.issueKeys.has(key)) return "already on GitHub";
  return null;
}

function addMixedPick(
  selection: Selection,
  pick: { readonly id: string; readonly text: string },
): void {
  if (new TextEncoder().encode(pick.text).length > 65536) {
    skip(selection, { id: pick.id, reason: "ticket too large" });
    return;
  }
  if (selection.picks.length < 20) selection.picks.push(pick);
}

function addMixedIssue(selection: Selection, issue: ReadyIssue): void {
  const text = ticketText(issue);
  if (text === null) {
    skip(selection, { id: String(issue.number), reason: "invalid issue url" });
    return;
  }
  addMixedPick(selection, { id: String(issue.number), text });
}

function addMixedBead(selection: Selection, bead: ReadyBead): void {
  const description = markerSafe(bead.description.trim());
  const criteria = markerSafe(bead.acceptanceCriteria.trim());
  const body = description === "" ? "\n\n" : `\n\n${description}`;
  const criteriaSection =
    criteria === ""
      ? ""
      : `${description === "" ? "" : "\n\n"}## Acceptance criteria\n\n${criteria}`;
  addMixedPick(selection, {
    id: beadPickId(bead.id),
    text: `# ${singleLine(bead.title)}\n\nUseBeads bead: ${bead.tracker}/${bead.id}${body}${criteriaSection}`,
  });
}

interface MixedSelectionRequest {
  readonly beads: readonly ReadyBead[];
  readonly states: readonly BlockerState[];
  readonly active: readonly string[];
}

export function mixedSelected(
  ready: readonly ReadyIssue[],
  request: MixedSelectionRequest,
): Selection {
  const { beads, states, active } = request;
  const known = new Map(states.map((item) => [item.number, item.state]));
  const issueKeys = new Set<string>();
  for (const issue of ready) {
    const key = issueKeyOf(issue);
    if (key !== null) issueKeys.add(key);
  }
  const candidates = mixedCandidates(ready, beads);
  const result: Selection = { picks: [], skipped: [] };
  for (const candidate of candidates) {
    const id = mixedId(candidate);
    const reason =
      candidate.kind === "issue"
        ? mixedIssueReason(candidate.issue, { known, active })
        : mixedBeadReason(candidate.bead, { issueKeys, active });
    if (reason !== null) {
      skip(result, { id, reason });
      continue;
    }
    if (candidate.kind === "issue") addMixedIssue(result, candidate.issue);
    else addMixedBead(result, candidate.bead);
  }
  return bounded(result, candidates.map(mixedId));
}
