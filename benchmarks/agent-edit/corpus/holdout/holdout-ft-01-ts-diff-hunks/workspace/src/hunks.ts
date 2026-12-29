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
  const windows: HunkWindow[] = [];
  for (const line of changedLines) {
    windows.push({ start: line - context, end: line + context });
  }
  return windows;
}
