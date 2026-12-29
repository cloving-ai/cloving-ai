export interface HunkWindow {
  readonly start: number;
  readonly end: number;
}

export function groupHunks(
  changedLines: readonly number[],
  totalLines: number,
  context: number,
): HunkWindow[] {
  if (changedLines.length === 0) return [];
  const sorted = [...changedLines].sort((a, b) => a - b);
  const merged: Array<{ start: number; end: number }> = [];
  for (const line of sorted) {
    const start = Math.max(1, line - context);
    const end = Math.min(totalLines, line + context);
    const last = merged[merged.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      merged.push({ start, end });
    }
  }
  return merged;
}
