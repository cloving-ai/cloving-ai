export interface Semver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

export function parseSemver(raw: string): Semver {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  if (!match) throw new Error(`Invalid semver: ${raw}`);
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function compareSemver(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

export function satisfiesCaret(versionRaw: string, rangeRaw: string): boolean {
  if (!rangeRaw.startsWith("^")) {
    throw new Error(`Expected caret range: ${rangeRaw}`);
  }
  const version = parseSemver(versionRaw);
  const base = parseSemver(rangeRaw.slice(1));
  if (compareSemver(version, base) < 0) return false;
  const upper: Semver = { major: base.major + 1, minor: 0, patch: 0 };
  return compareSemver(version, upper) < 0;
}
