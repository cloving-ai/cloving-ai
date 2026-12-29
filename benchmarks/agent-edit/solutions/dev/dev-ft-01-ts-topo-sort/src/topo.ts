export type DirectedEdge = readonly [from: string, to: string];

export function topoSort(nodes: readonly string[], edges: readonly DirectedEdge[]): string[] {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n, 0);
    adj.set(n, []);
  }
  for (const [from, to] of edges) {
    if (!adj.has(from)) {
      adj.set(from, []);
      inDegree.set(from, 0);
    }
    if (!adj.has(to)) {
      adj.set(to, []);
      inDegree.set(to, 0);
    }
    adj.get(from)!.push(to);
    inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
  }
  const ready: string[] = [];
  for (const [n, deg] of inDegree) {
    if (deg === 0) ready.push(n);
  }
  ready.sort();
  const out: string[] = [];
  while (ready.length > 0) {
    const cur = ready.shift()!;
    out.push(cur);
    for (const next of adj.get(cur) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        ready.push(next);
        ready.sort();
      }
    }
  }
  if (out.length !== inDegree.size) {
    throw new Error("Cycle detected");
  }
  return out;
}
