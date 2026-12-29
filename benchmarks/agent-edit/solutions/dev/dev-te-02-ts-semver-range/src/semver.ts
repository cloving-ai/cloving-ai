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
  let upper: Semver;
  if (base.major > 0) {
    upper = { major: base.major + 1, minor: 0, patch: 0 };
  } else if (base.minor > 0) {
    upper = { major: 0, minor: base.minor + 1, patch: 0 };
  } else {
    upper = { major: 0, minor: 0, patch: base.patch + 1 };
  }
  return compareSemver(version, upper) < 0;
}
